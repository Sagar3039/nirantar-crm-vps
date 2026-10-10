import React, { useState } from "react";
import {
  MessageSquare,
  GitBranch,
  Zap,
  Building2,
  CheckCircle2,
  ArrowRight,
  Shield,
  Layers,
  Sparkles,
  Cpu
} from "lucide-react";
import { cn } from "@/lib/utils";

export default function ProductPillars() {
  const [activePillar, setActivePillar] = useState(0);

  const pillars = [
    {
      id: "omnichannel",
      badge: "Unified Communication",
      title: "Omnichannel Inbox & Telephony Suite",
      tagline: "Every call, text, WhatsApp & email in one consolidated timeline",
      description:
        "Eliminate tab switching forever. Nirantar combines native Twilio Voice WebRTC calling, official WhatsApp Business API, 2-way SMS with real delivery callbacks, and Twilio SendGrid email into a single high-velocity conversation hub.",
      icon: MessageSquare,
      color: "from-blue-600 to-cyan-500",
      accent: "text-blue-400 bg-blue-500/10 border-blue-500/30",
      highlights: [
        "In-browser WebRTC power dialer with hold, mute, and blind transfer",
        "Automatic call activity logging with recordings & voicemail drop",
        "Official WhatsApp Business integration with 24h session detection",
        "Real-time SMS delivery status (Sent → Delivered → Read callbacks)",
        "Twilio SendGrid transactional and broadcast email engine"
      ],
      codeSnippet: `// Unified Twilio & SendGrid Event Dispatcher
const response = await nirantar.dispatch({
  to: "+14158902194",
  channels: ["whatsapp", "sms", "voice"],
  template: "instant_speed_to_lead",
  autoDial: true,
  logActivity: true
});`
    },
    {
      id: "pipeline",
      badge: "Revenue Acceleration",
      title: "Intelligent Sales Pipeline & Deals",
      tagline: "Visual Kanban pipelines with automated deal progression",
      description:
        "Empower your reps to close more deals with zero manual data entry. Track deal stages, win probabilities, expected close dates, and automatically advance prospects through your revenue funnel.",
      icon: GitBranch,
      color: "from-purple-600 to-indigo-500",
      accent: "text-purple-400 bg-purple-500/10 border-purple-500/30",
      highlights: [
        "Custom drag-and-drop Kanban boards per sub-account or sales pod",
        "Automated stage triggers (e.g. advance to 'Negotiation' on contract send)",
        "Win-probability weighting and realtime revenue forecasting",
        "SLA alerts when a high-value opportunity sits idle for &gt; 24 hours",
        "Instant Stripe invoice generation and payment link creation"
      ],
      codeSnippet: `// Automated Pipeline Deal Trigger
pipeline.onStageChange("Proposal Sent", async (deal) => {
  await deal.sendWhatsAppReminder({ delay: "48h" });
  await deal.notifyAssignedRep("Follow-up required");
  await deal.updateRevenueForecast({ probability: 0.85 });
});`
    },
    {
      id: "automation",
      badge: "No-Code Workflows",
      title: "Event-Driven Automation Engine",
      tagline: "Build multi-branch logic, auto-responders & webhooks in minutes",
      description:
        "Respond to high-intent leads in under 30 seconds. Nirantar's visual automation engine connects website forms, inbound webhooks, and ad campaigns directly to dialer queues and omnichannel sequences.",
      icon: Zap,
      color: "from-amber-500 to-rose-500",
      accent: "text-amber-400 bg-amber-500/10 border-amber-500/30",
      highlights: [
        "100+ pre-built recipe templates for lead capture, follow-up, and onboarding",
        "Conditional if/else branching based on custom fields, tags, and deal value",
        "Time-delay sequences with smart business-hours scheduling",
        "Incoming & outgoing webhook triggers for seamless external syncing",
        "Built-in deduplication by MessageSid and CallSid"
      ],
      codeSnippet: `// Multi-Step Automation Trigger
trigger("lead_form_submitted")
  .condition(lead => lead.score > 75)
  .action("send_sms", { text: "Hey {{first_name}}, booking your demo now!" })
  .action("queue_webrtc_call", { timeout: "45s" })
  .delay("2h")
  .action("sendgrid_email", { template: "case_study" });`
    },
    {
      id: "agency",
      badge: "Enterprise Scale",
      title: "Multi-Tenant Agency Operating System",
      tagline: "One master console. Unlimited client sub-accounts & snapshots.",
      description:
        "Built from the ground up for agencies and multi-brand enterprises. Manage dozens or hundreds of client workspaces with strict database isolation, instant snapshot cloning, and dedicated Twilio phone provisioning.",
      icon: Building2,
      color: "from-emerald-600 to-teal-500",
      accent: "text-emerald-400 bg-emerald-500/10 border-emerald-500/30",
      highlights: [
        "Strict Firestore role-based security & sub-account sandboxing",
        "Account Snapshots: Clone pipelines, automations, and templates in 1 click",
        "Dedicated Twilio phone numbers and WhatsApp senders per sub-account",
        "Role-based staff permissions (Agency Admin vs. Sub-Account Operator)",
        "Affiliate portal and partner program management built-in"
      ],
      codeSnippet: `// Sub-Account Provisioning & Snapshot Cloner
const subAccount = await nirantar.agency.createSubAccount({
  name: "Acme Dental Care",
  snapshotId: "healthcare_leadgen_v2",
  provisionTwilioNumber: true,
  assignUsers: ["staff_uid_9281"]
});`
    }
  ];

  return (
    <section id="features" className="py-20 lg:py-32 bg-slate-950 text-white relative overflow-hidden">
      {/* Background Decor */}
      <div className="absolute top-1/2 left-0 w-[500px] h-[500px] bg-blue-600/10 blur-[150px] rounded-full pointer-events-none" />

      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 relative">
        {/* Section Header */}
        <div className="text-center max-w-3xl mx-auto space-y-4 mb-16">
          <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-blue-500/10 border border-blue-500/30 text-blue-300 text-xs font-semibold">
            <Layers className="w-3.5 h-3.5 text-blue-400" />
            <span>Platform Architecture & Capabilities</span>
          </div>

          <h2 className="text-3xl sm:text-5xl font-extrabold tracking-tight text-slate-100">
            Engineered for Modern Revenue Teams
          </h2>

          <p className="text-base sm:text-lg text-slate-400 font-normal">
            Four powerful pillars designed to replace bloated, fragmented tech stacks with one unified, blazing-fast CRM powerhouse.
          </p>
        </div>

        {/* Interactive Pillar Selector Tabs */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 mb-10">
          {pillars.map((pillar, idx) => (
            <button
              key={idx}
              onClick={() => setActivePillar(idx)}
              className={cn(
                "p-4 rounded-2xl border text-left transition-all duration-200 cursor-pointer relative",
                activePillar === idx
                  ? "bg-slate-900 border-blue-500 shadow-xl shadow-blue-500/10"
                  : "bg-slate-900/40 border-slate-800/80 hover:bg-slate-900/70 hover:border-slate-700"
              )}
            >
              <div className="flex items-center gap-3 mb-2">
                <div
                  className={cn(
                    "w-8 h-8 rounded-lg flex items-center justify-center flex-shrink-0",
                    activePillar === idx ? "bg-blue-600 text-white" : "bg-slate-800 text-slate-400"
                  )}
                >
                  <pillar.icon className="w-4 h-4" />
                </div>
                <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                  {pillar.badge}
                </span>
              </div>
              <h4 className="text-sm font-bold text-white line-clamp-1">{pillar.title}</h4>
              {activePillar === idx && (
                <span className="absolute -bottom-[1px] left-6 right-6 h-[2px] bg-gradient-to-r from-blue-500 to-indigo-500" />
              )}
            </button>
          ))}
        </div>

        {/* Selected Pillar Feature Showcase Card */}
        {(() => {
          const p = pillars[activePillar];
          return (
            <div className="rounded-3xl border border-slate-800 bg-slate-900/80 backdrop-blur-xl p-6 sm:p-10 shadow-2xl grid grid-cols-1 lg:grid-cols-12 gap-8 items-center animate-in fade-in-0 duration-300">
              {/* Left Details */}
              <div className="lg:col-span-7 space-y-6">
                <div className="space-y-2">
                  <span className={cn("inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold border", p.accent)}>
                    <Sparkles className="w-3 h-3" />
                    {p.badge}
                  </span>
                  <h3 className="text-2xl sm:text-3xl font-extrabold text-white">
                    {p.title}
                  </h3>
                  <p className="text-base font-semibold text-blue-300">
                    {p.tagline}
                  </p>
                  <p className="text-sm text-slate-400 leading-relaxed pt-1">
                    {p.description}
                  </p>
                </div>

                {/* Feature Checklist */}
                <div className="space-y-2.5 pt-2">
                  {p.highlights.map((h, i) => (
                    <div key={i} className="flex items-start gap-2.5 text-xs text-slate-300">
                      <CheckCircle2 className="w-4 h-4 text-emerald-400 flex-shrink-0 mt-0.5" />
                      <span>{h}</span>
                    </div>
                  ))}
                </div>

                <div className="pt-2 flex items-center gap-3">
                  <a
                    href="#pricing"
                    className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold shadow-md shadow-blue-600/30 transition-all"
                  >
                    <span>Get Started with {p.badge}</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </a>
                </div>
              </div>

              {/* Right Technical Code / Engine Preview */}
              <div className="lg:col-span-5 rounded-2xl border border-slate-800 bg-slate-950 p-4 shadow-xl space-y-3 font-mono text-xs">
                <div className="flex items-center justify-between pb-2 border-b border-slate-800 text-[11px] text-slate-400">
                  <div className="flex items-center gap-2">
                    <Cpu className="w-3.5 h-3.5 text-blue-400" />
                    <span>Nirantar Core Engine v2.4</span>
                  </div>
                  <span className="text-[10px] text-emerald-400 font-bold">ACTIVE</span>
                </div>

                <pre className="text-[11px] text-blue-300 overflow-x-auto p-2 bg-slate-900/60 rounded-xl leading-relaxed custom-scrollbar">
                  <code>{p.codeSnippet}</code>
                </pre>

                <div className="p-3 rounded-xl bg-slate-900/60 border border-slate-800 space-y-1 font-sans text-xs">
                  <div className="flex items-center gap-2 text-white font-bold">
                    <Shield className="w-3.5 h-3.5 text-emerald-400" />
                    <span>Zero Credential Leakage</span>
                  </div>
                  <p className="text-[11px] text-slate-400">
                    Twilio auth tokens & SendGrid secrets are encrypted in server-side Firestore security rules — never exposed to client browsers.
                  </p>
                </div>
              </div>
            </div>
          );
        })()}
      </div>
    </section>
  );
}
