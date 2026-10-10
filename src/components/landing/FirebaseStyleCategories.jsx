import React from "react";
import { ArrowRight, MessageSquare, PhoneCall, GitBranch, Zap, Building2, Mail, Layers } from "lucide-react";

export default function FirebaseStyleCategories() {
  const engageProducts = [
    { name: "Omnichannel Conversations Hub", icon: MessageSquare, href: "#engage" },
    { name: "In-Browser Twilio WebRTC Dialer", icon: PhoneCall, href: "#engage" },
    { name: "WhatsApp Business API & 2-Way SMS", icon: MessageSquare, href: "#engage" },
    { name: "Visual Kanban Sales Pipelines", icon: GitBranch, href: "#engage" },
  ];

  const automateProducts = [
    { name: "Event-Driven Workflow Automation", icon: Zap, href: "#automate" },
    { name: "Multi-Tenant Agency Sub-Accounts", icon: Building2, href: "#automate" },
    { name: "1-Click Account Snapshots", icon: Layers, href: "#automate" },
    { name: "SendGrid V3 Email Campaigns", icon: Mail, href: "#automate" },
  ];

  return (
    <section id="engage" className="py-16 sm:py-20 bg-white text-slate-900 border-b border-slate-200/80">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-10 lg:gap-14">
          {/* Column 1: ENGAGE */}
          <div className="space-y-6 flex flex-col justify-between">
            <div className="space-y-3">
              <span className="text-xs font-mono font-bold uppercase tracking-widest text-blue-600 bg-blue-50 px-2 py-0.5 rounded-md border border-blue-100">
                ENGAGE
              </span>
              <h2 className="text-2xl sm:text-3xl font-extrabold text-slate-950 leading-snug">
                Capture leads quickly and close deals with products that scale globally
              </h2>
              <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
                Empower your sales reps with unified messaging across Twilio Voice, WhatsApp, and SMS. Accelerate pipeline velocity without switching tabs or losing context.
              </p>
            </div>

            {/* Product list rows with right arrow */}
            <div className="space-y-2.5 pt-2">
              {engageProducts.map((p, i) => (
                <a
                  key={i}
                  href={p.href}
                  className="flex items-center justify-between p-3.5 rounded-2xl bg-slate-50/80 hover:bg-white border border-slate-200/70 hover:border-blue-400/60 shadow-2xs hover:shadow-md transition-all duration-150 group"
                >
                  <div className="flex items-center gap-3">
                    <div className="w-8 h-8 rounded-xl bg-blue-50 border border-blue-100 text-blue-600 flex items-center justify-center group-hover:bg-blue-600 group-hover:text-white transition-colors">
                      <p.icon className="w-4 h-4" />
                    </div>
                    <span className="text-xs font-bold text-slate-800 group-hover:text-slate-950 transition-colors">
                      {p.name}
                    </span>
                  </div>
                  <ArrowRight className="w-4 h-4 text-slate-400 group-hover:text-blue-600 group-hover:translate-x-0.5 transition-all" />
                </a>
              ))}
            </div>

            <div className="pt-2">
              <a
                href="#pricing"
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-full border border-slate-300 bg-white hover:bg-slate-50 text-xs font-bold text-slate-800 shadow-2xs transition-colors"
              >
                <span>View all Engage products</span>
              </a>
            </div>
          </div>

          {/* Column 2: AUTOMATE */}
          <div className="space-y-6 flex flex-col justify-between">
            <div className="space-y-3">
              <span className="text-xs font-mono font-bold uppercase tracking-widest text-indigo-600 bg-indigo-50 px-2 py-0.5 rounded-md border border-indigo-100">
                AUTOMATE
              </span>
              <h2 className="text-2xl sm:text-3xl font-extrabold text-slate-950 leading-snug">
                Run your revenue engine with confidence and scale sub-accounts effortlessly
              </h2>
              <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
                Automate multi-step follow-up sequences, route inbound calls, provision client sub-accounts in seconds, and duplicate proven systems using Account Snapshots.
              </p>
            </div>

            {/* Product list rows with right arrow */}
            <div className="space-y-2.5 pt-2">
              {automateProducts.map((p, i) => (
                <a
                  key={i}
                  href={p.href}
                  className="flex items-center justify-between p-3.5 rounded-2xl bg-slate-50/80 hover:bg-white border border-slate-200/70 hover:border-indigo-400/60 shadow-2xs hover:shadow-md transition-all duration-150 group"
                >
                  <div className="flex items-center gap-3">
                    <div className="w-8 h-8 rounded-xl bg-indigo-50 border border-indigo-100 text-indigo-600 flex items-center justify-center group-hover:bg-indigo-600 group-hover:text-white transition-colors">
                      <p.icon className="w-4 h-4" />
                    </div>
                    <span className="text-xs font-bold text-slate-800 group-hover:text-slate-950 transition-colors">
                      {p.name}
                    </span>
                  </div>
                  <ArrowRight className="w-4 h-4 text-slate-400 group-hover:text-indigo-600 group-hover:translate-x-0.5 transition-all" />
                </a>
              ))}
            </div>

            <div className="pt-2">
              <a
                href="#pricing"
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-full border border-slate-300 bg-white hover:bg-slate-50 text-xs font-bold text-slate-800 shadow-2xs transition-colors"
              >
                <span>View all Automate products</span>
              </a>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
