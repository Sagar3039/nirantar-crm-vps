import React from "react";
import { ArrowRight, PhoneCall, MessageSquare, Building2, CreditCard, GitBranch } from "lucide-react";

export default function FeatureHighlights() {
  return (
    <div className="bg-white text-slate-900 py-16 lg:py-24 space-y-20">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 space-y-20">
        {/* Block 1: AI & Omnichannel Telephony */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-center">
          {/* Left Solid Card with 2 floating tiles */}
          <div className="lg:col-span-6 rounded-3xl bg-amber-600 p-8 sm:p-10 shadow-xl flex items-center justify-center">
            <div className="grid grid-cols-2 gap-4 w-full max-w-md">
              {/* Tile 1 */}
              <div className="rounded-2xl bg-white/95 backdrop-blur-md p-5 text-center shadow-lg space-y-2 flex flex-col items-center justify-center">
                <div className="w-12 h-12 rounded-full bg-rose-500 text-white flex items-center justify-center shadow-md">
                  <PhoneCall className="w-6 h-6" />
                </div>
                <span className="text-xs font-bold text-slate-900 leading-tight">
                  Twilio WebRTC Dialer
                </span>
                <span className="text-[10px] text-slate-500 font-medium">Native Browser Calling</span>
              </div>

              {/* Tile 2 */}
              <div className="rounded-2xl bg-white/95 backdrop-blur-md p-5 text-center shadow-lg space-y-2 flex flex-col items-center justify-center">
                <div className="w-12 h-12 rounded-full bg-emerald-500 text-white flex items-center justify-center shadow-md">
                  <MessageSquare className="w-6 h-6" />
                </div>
                <span className="text-xs font-bold text-slate-900 leading-tight">
                  WhatsApp Business API
                </span>
                <span className="text-[10px] text-slate-500 font-medium">Official 2-Way Sync</span>
              </div>
            </div>
          </div>

          {/* Right Text */}
          <div className="lg:col-span-6 space-y-4 lg:pl-6">
            <span className="text-xs font-mono font-bold uppercase tracking-widest text-slate-500">
              COMMUNICATIONS SUITE
            </span>
            <h3 className="text-3xl sm:text-4xl font-extrabold text-slate-900 leading-tight">
              Easily connect Nirantar with Twilio and the latest AI technology
            </h3>
            <p className="text-sm text-slate-600 leading-relaxed">
              Place crystal-clear phone calls right from your web browser with automated voicemail drops, in-call transfer, call recording, and real-time delivery callbacks for every SMS and WhatsApp message.
            </p>
            <div className="pt-2">
              <a
                href="#pricing"
                className="inline-flex items-center gap-1.5 px-5 py-2 rounded-full border border-amber-600/30 text-amber-800 bg-amber-50 hover:bg-amber-100 text-xs font-bold transition-colors"
              >
                <span>View telephony options</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </a>
            </div>
          </div>
        </div>

        {/* Block 2: Account Snapshots & Cloner (Inverted layout) */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-center">
          {/* Left Text */}
          <div className="lg:col-span-6 space-y-4 lg:pr-6 order-2 lg:order-1">
            <span className="text-xs font-mono font-bold uppercase tracking-widest text-slate-500">
              ACCOUNT SNAPSHOTS
            </span>
            <h3 className="text-3xl sm:text-4xl font-extrabold text-slate-900 leading-tight">
              Deploy pre-packaged, complete CRM bundles to automate client onboarding
            </h3>
            <p className="text-sm text-slate-600 leading-relaxed">
              Build your winning formula once. Use Nirantar Account Snapshots to clone entire sales pipelines, custom tags, email sequences, and automation workflows into new client sub-accounts in a single click.
            </p>
            <div className="pt-2">
              <a
                href="#pricing"
                className="inline-flex items-center gap-1.5 px-5 py-2 rounded-full border border-amber-600/30 text-amber-800 bg-amber-50 hover:bg-amber-100 text-xs font-bold transition-colors"
              >
                <span>Explore Snapshots</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </a>
            </div>
          </div>

          {/* Right Solid Card with 3 floating tiles */}
          <div className="lg:col-span-6 rounded-3xl bg-blue-600 p-6 sm:p-10 shadow-xl flex items-center justify-center order-1 lg:order-2">
            <div className="grid grid-cols-3 gap-3 w-full max-w-lg">
              {/* Tile 1 */}
              <div className="rounded-2xl bg-white/95 backdrop-blur-md p-4 text-center shadow-lg space-y-2 flex flex-col items-center justify-center">
                <div className="w-10 h-10 rounded-full bg-blue-600 text-white flex items-center justify-center shadow-sm">
                  <GitBranch className="w-5 h-5" />
                </div>
                <span className="text-xs font-bold text-slate-900 leading-tight line-clamp-2">
                  Sales Funnel Snapshot
                </span>
              </div>

              {/* Tile 2 */}
              <div className="rounded-2xl bg-white/95 backdrop-blur-md p-4 text-center shadow-lg space-y-2 flex flex-col items-center justify-center">
                <div className="w-10 h-10 rounded-full bg-indigo-600 text-white flex items-center justify-center shadow-sm">
                  <Building2 className="w-5 h-5" />
                </div>
                <span className="text-xs font-bold text-slate-900 leading-tight line-clamp-2">
                  Agency Multi-Tenant
                </span>
              </div>

              {/* Tile 3 */}
              <div className="rounded-2xl bg-white/95 backdrop-blur-md p-4 text-center shadow-lg space-y-2 flex flex-col items-center justify-center">
                <div className="w-10 h-10 rounded-full bg-cyan-600 text-white flex items-center justify-center shadow-sm">
                  <CreditCard className="w-5 h-5" />
                </div>
                <span className="text-xs font-bold text-slate-900 leading-tight line-clamp-2">
                  Stripe Deal Invoicing
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
