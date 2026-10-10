import React, { useState } from "react";
import {
  UserPlus,
  PhoneCall,
  GitBranch,
  CheckCircle,
  ArrowRight,
  Zap,
  CreditCard
} from "lucide-react";
import { cn } from "@/lib/utils";

export default function WorkflowStory() {
  const [activeStep, setActiveStep] = useState(0);

  const steps = [
    {
      number: "01",
      title: "Capture & Enrich",
      subtitle: "Instant lead ingestion with zero leakage",
      icon: UserPlus,
      color: "from-blue-600 to-cyan-500",
      description:
        "Every lead from Facebook Lead Ads, web forms, or incoming phone calls is automatically enriched with company details, deduped, and assigned to the right sub-account in real time.",
      details: [
        "Inbound webhook ingestion in under 100ms",
        "Phone number E.164 formatting & validation before API calls",
        "Lead scoring and high-intent tag categorization",
        "Automatic round-robin rep assignment"
      ],
      metric: "< 100ms",
      metricLabel: "Lead Ingestion Latency"
    },
    {
      number: "02",
      title: "Omnichannel Speed-to-Lead",
      subtitle: "Engage across WhatsApp, SMS & Voice in under 30s",
      icon: PhoneCall,
      color: "from-emerald-600 to-teal-500",
      description:
        "Strike while intent is boiling hot. Nirantar automatically dispatches a personalized WhatsApp greeting or 2-way SMS, and rings your sales reps with an in-browser WebRTC call connect.",
      details: [
        "Instant WhatsApp template & SMS 2-way reply channel",
        "Live delivery status tracking (Sent → Delivered → Failed)",
        "One-click browser dialer with no softphone hardware needed",
        "Automatic voicemail drops when leads don't answer"
      ],
      metric: "28 Sec",
      metricLabel: "Avg Speed-to-Lead Response"
    },
    {
      number: "03",
      title: "Pipeline Automation",
      subtitle: "Smart deal tracking with zero manual data entry",
      icon: GitBranch,
      color: "from-purple-600 to-indigo-500",
      description:
        "Keep your pipeline flowing automatically. Deals advance stages as emails are opened, phone calls finish, or contracts are viewed. Reps get automatic reminders before high-value deals go cold.",
      details: [
        "Visual drag-and-drop Kanban pipeline boards",
        "Automated stage triggers and task generation",
        "Weighted revenue forecasting and deal velocity tracking",
        "Real-time Firestore sync across all team members"
      ],
      metric: "+42%",
      metricLabel: "Deal Velocity Lift"
    },
    {
      number: "04",
      title: "Closing & Multi-Tenant Scale",
      subtitle: "Collect payments & provision accounts in 1 click",
      icon: CreditCard,
      color: "from-amber-500 to-rose-500",
      description:
        "Seal the deal with integrated Stripe billing and contract generation. If you're an agency, automatically spin up a dedicated client sub-account pre-loaded with your proven snapshot templates.",
      details: [
        "Native Stripe payment links and recurring billing support",
        "One-click agency snapshot deployment",
        "Automated onboarding drip sequences via SendGrid",
        "Full client permission gating and sub-account isolation"
      ],
      metric: "3.4x",
      metricLabel: "Agency Client Retention"
    }
  ];

  return (
    <section className="py-20 lg:py-32 bg-slate-900 border-y border-slate-800/80 text-white relative">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        {/* Section Header */}
        <div className="text-center max-w-3xl mx-auto space-y-4 mb-16">
          <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-500/10 border border-emerald-500/30 text-emerald-400 text-xs font-semibold">
            <Zap className="w-3.5 h-3.5" />
            <span>End-to-End Revenue Lifecycle</span>
          </div>

          <h2 className="text-3xl sm:text-5xl font-extrabold tracking-tight text-slate-100">
            From First Touch to Closed Deal
          </h2>

          <p className="text-base sm:text-lg text-slate-400 font-normal">
            See how Nirantar streamlines every step of your customer journey into an automated, high-converting revenue engine.
          </p>
        </div>

        {/* Step-by-Step Interactive Progression */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-center">
          {/* Steps Navigation Sidebar */}
          <div className="lg:col-span-5 space-y-3">
            {steps.map((s, idx) => (
              <div
                key={idx}
                onClick={() => setActiveStep(idx)}
                className={cn(
                  "p-4 sm:p-5 rounded-2xl border transition-all duration-200 cursor-pointer flex items-start gap-4",
                  activeStep === idx
                    ? "bg-slate-950 border-blue-500 shadow-xl shadow-blue-500/10"
                    : "bg-slate-950/40 border-slate-800/80 hover:bg-slate-950/70 hover:border-slate-700"
                )}
              >
                <div
                  className={cn(
                    "w-10 h-10 rounded-xl flex items-center justify-center font-mono font-bold text-sm flex-shrink-0 transition-transform",
                    activeStep === idx
                      ? "bg-gradient-to-tr from-blue-600 to-indigo-600 text-white scale-105 shadow-md shadow-blue-600/30"
                      : "bg-slate-800 text-slate-400"
                  )}
                >
                  {s.number}
                </div>

                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between">
                    <h4
                      className={cn(
                        "text-sm font-bold transition-colors",
                        activeStep === idx ? "text-white" : "text-slate-300"
                      )}
                    >
                      {s.title}
                    </h4>
                    {activeStep === idx && (
                      <span className="text-[10px] bg-blue-500/20 text-blue-300 font-bold px-2 py-0.5 rounded">
                        Active Step
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-slate-400 line-clamp-1 mt-0.5">
                    {s.subtitle}
                  </p>
                </div>
              </div>
            ))}
          </div>

          {/* Detailed Stage Visualizer Display */}
          <div className="lg:col-span-7">
            {(() => {
              const current = steps[activeStep];
              return (
                <div className="rounded-3xl border border-slate-800 bg-slate-950 p-6 sm:p-8 shadow-2xl space-y-6 animate-in fade-in-0 duration-300">
                  <div className="flex items-center justify-between border-b border-slate-800 pb-4">
                    <div className="flex items-center gap-3">
                      <div className="w-10 h-10 rounded-xl bg-blue-600/20 border border-blue-500/30 flex items-center justify-center text-blue-400">
                        <current.icon className="w-5 h-5" />
                      </div>
                      <div>
                        <span className="text-[10px] font-mono uppercase tracking-wider text-slate-400">
                          Step {current.number} / 04
                        </span>
                        <h3 className="text-xl font-bold text-white">
                          {current.title}
                        </h3>
                      </div>
                    </div>

                    <div className="text-right">
                      <p className="text-2xl font-extrabold text-transparent bg-clip-text bg-gradient-to-r from-blue-400 to-cyan-300 font-mono">
                        {current.metric}
                      </p>
                      <p className="text-[10px] text-slate-400 font-medium">
                        {current.metricLabel}
                      </p>
                    </div>
                  </div>

                  <p className="text-sm text-slate-300 leading-relaxed">
                    {current.description}
                  </p>

                  {/* Checklist Grid */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2">
                    {current.details.map((d, i) => (
                      <div
                        key={i}
                        className="p-3 rounded-xl bg-slate-900/80 border border-slate-800 flex items-start gap-2.5 text-xs text-slate-300"
                      >
                        <CheckCircle className="w-4 h-4 text-emerald-400 flex-shrink-0 mt-0.5" />
                        <span>{d}</span>
                      </div>
                    ))}
                  </div>

                  {/* Next Step Action Button */}
                  <div className="pt-2 flex items-center justify-between border-t border-slate-800">
                    <span className="text-xs text-slate-400">
                      Step {activeStep + 1} of 4 in the Nirantar Revenue Flywheel
                    </span>
                    <button
                      onClick={() =>
                        setActiveStep((activeStep + 1) % steps.length)
                      }
                      className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-white text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer"
                    >
                      <span>Next Step</span>
                      <ArrowRight className="w-3.5 h-3.5 text-blue-400" />
                    </button>
                  </div>
                </div>
              );
            })()}
          </div>
        </div>
      </div>
    </section>
  );
}
