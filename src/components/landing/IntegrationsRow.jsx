import React from "react";
import { PhoneCall, MessageSquare, Mail, CreditCard, Calendar, Zap, Terminal, Share2 } from "lucide-react";

export default function IntegrationsRow() {
  const tools = [
    { name: "Twilio Voice", icon: PhoneCall, color: "text-red-500 bg-red-50" },
    { name: "Twilio SMS", icon: MessageSquare, color: "text-blue-500 bg-blue-50" },
    { name: "WhatsApp API", icon: MessageSquare, color: "text-emerald-500 bg-emerald-50" },
    { name: "SendGrid Email", icon: Mail, color: "text-purple-500 bg-purple-50" },
    { name: "Stripe Billing", icon: CreditCard, color: "text-indigo-500 bg-indigo-50" },
    { name: "Google Calendar", icon: Calendar, color: "text-amber-500 bg-amber-50" },
    { name: "Meta Lead Ads", icon: Zap, color: "text-cyan-500 bg-cyan-50" },
    { name: "Zapier Sync", icon: Share2, color: "text-orange-500 bg-orange-50" },
    { name: "REST Webhooks", icon: Terminal, color: "text-slate-700 bg-slate-100" },
  ];

  return (
    <section id="integrations" className="py-16 bg-slate-50 border-y border-slate-200 text-center">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 space-y-6">
        <div className="space-y-2">
          <span className="text-xs font-mono font-bold uppercase tracking-widest text-slate-500">
            THIRD-PARTY & CARRIER INTEGRATIONS
          </span>
          <h2 className="text-2xl sm:text-3xl font-extrabold text-slate-900">
            Easily integrate Nirantar with your team's favorite tools.
          </h2>
        </div>

        {/* Clean horizontal row of integration icons */}
        <div className="grid grid-cols-3 sm:grid-cols-5 lg:grid-cols-9 gap-4 pt-6">
          {tools.map((t, idx) => (
            <div
              key={idx}
              className="flex flex-col items-center justify-center p-3 rounded-2xl bg-white border border-slate-200/80 shadow-xs hover:shadow-md hover:border-slate-300 transition-all duration-150 group"
            >
              <div className={`w-11 h-11 rounded-xl flex items-center justify-center mb-2 shadow-xs group-hover:scale-105 transition-transform ${t.color}`}>
                <t.icon className="w-5 h-5" />
              </div>
              <span className="text-xs font-bold text-slate-800 leading-tight">
                {t.name}
              </span>
            </div>
          ))}
        </div>

        <div className="pt-4">
          <a
            href="#developers"
            className="inline-flex items-center gap-1.5 px-6 py-2 rounded-full border border-slate-300 bg-white hover:bg-slate-50 text-xs font-bold text-slate-800 shadow-xs transition-colors"
          >
            <span>Learn more about integrations</span>
          </a>
        </div>
      </div>
    </section>
  );
}
