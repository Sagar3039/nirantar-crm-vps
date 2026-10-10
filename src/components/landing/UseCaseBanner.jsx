import React from "react";
import { ArrowRight, Sparkles, CheckCircle2 } from "lucide-react";

export default function UseCaseBanner() {
  return (
    <section className="py-16 lg:py-24 bg-[#0b101b] text-white">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="rounded-3xl bg-[#111927] border border-slate-800 p-8 sm:p-12 lg:p-16 grid grid-cols-1 lg:grid-cols-12 gap-10 items-center">
          {/* Left Text */}
          <div className="lg:col-span-7 space-y-6">
            <span className="text-xs font-mono font-bold uppercase tracking-widest text-amber-400">
              COMMON USE CASES
            </span>
            <h2 className="text-2xl sm:text-4xl font-extrabold text-white leading-tight">
              Combine Nirantar products together to build a bulletproof revenue machine
            </h2>
            <p className="text-sm text-slate-300 leading-relaxed">
              Solve complex speed-to-lead challenges, eliminate rep data-entry friction, and synchronize marketing ad spend with real phone conversations and Stripe closed deals.
            </p>
            <div className="pt-2">
              <a
                href="#pricing"
                className="inline-flex items-center gap-2 px-6 py-2.5 rounded-full border border-slate-700 bg-slate-900 hover:bg-slate-800 text-xs font-bold text-slate-100 transition-colors"
              >
                <span>View solutions</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </a>
            </div>
          </div>

          {/* Right Visual Card Graphic */}
          <div className="lg:col-span-5 rounded-2xl bg-amber-600 p-6 sm:p-8 shadow-2xl space-y-4 text-slate-900">
            <div className="rounded-xl bg-white/95 backdrop-blur-md p-4 shadow-lg space-y-3">
              <div className="flex items-center justify-between pb-2 border-b border-slate-100">
                <span className="text-xs font-bold text-slate-800">Speed-to-Lead Flywheel</span>
                <span className="text-[10px] font-mono font-bold text-emerald-600 bg-emerald-50 px-2 py-0.5 rounded-full">
                  +380% Conversions
                </span>
              </div>
              <div className="space-y-2 text-xs">
                <div className="flex items-center gap-2 text-slate-700">
                  <CheckCircle2 className="w-4 h-4 text-emerald-500 flex-shrink-0" />
                  <span>Inbound Lead Webhook ingested in &lt; 100ms</span>
                </div>
                <div className="flex items-center gap-2 text-slate-700">
                  <CheckCircle2 className="w-4 h-4 text-emerald-500 flex-shrink-0" />
                  <span>Instant WhatsApp & 2-Way SMS greeting</span>
                </div>
                <div className="flex items-center gap-2 text-slate-700">
                  <CheckCircle2 className="w-4 h-4 text-emerald-500 flex-shrink-0" />
                  <span>In-Browser WebRTC Call connected to sales rep</span>
                </div>
              </div>
            </div>

            <div className="p-3 rounded-xl bg-black/20 text-white flex items-center justify-between text-xs font-bold">
              <span>Ready in 2 Minutes</span>
              <Sparkles className="w-4 h-4 text-amber-300" />
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
