import React, { useState } from "react";
import {
  Briefcase,
  Building2,
  Layers,
  Shield,
  Megaphone,
  CheckCircle2,
  ArrowRight,
  Users
} from "lucide-react";
import { cn } from "@/lib/utils";

export default function SolutionsSection() {
  const [selectedSolution, setSelectedSolution] = useState(0);

  const solutions = [
    {
      id: "sales",
      title: "Sales & Revenue Teams",
      badge: "High Velocity",
      icon: Briefcase,
      headline: "Close deals in half the time with native WebRTC telephony and instant 2-way SMS",
      desc: "Stop letting hot inbound leads sit idle. Nirantar equips reps with browser click-to-dial, automatic call recordings, automated follow-ups, and visual pipeline management in one slick interface.",
      benefits: [
        "Instant click-to-dial in browser with zero extra hardware",
        "Automated WhatsApp & SMS templates sent with 1 click",
        "Dynamic lead prioritization based on deal size and activity",
        "Detailed rep activity tracking and call duration leaderboards"
      ],
      quote: "Our speed-to-lead dropped from 3 hours to 42 seconds. Deal closes went up 38% in the first quarter.",
      author: "David Chen, VP Sales @ Horizon SaaS"
    },
    {
      id: "agencies",
      title: "Marketing Agencies & Resellers",
      badge: "Multi-Tenant OS",
      icon: Building2,
      headline: "Run 100+ client sub-accounts from a single master agency command center",
      desc: "Clone proven funnels, pipelines, and automations in seconds using Account Snapshots. Provision custom Twilio numbers and WhatsApp sandboxes for every client with zero cross-tenant data leakage.",
      benefits: [
        "Unlimited client sub-accounts with isolated Firestore rules",
        "Account Snapshots to duplicate entire systems in 1 click",
        "Dedicated Twilio phone number assignment per client",
        "Affiliate tracking and client seat management"
      ],
      quote: "Nirantar allowed us to 4x our monthly retainer clients without hiring additional operations managers.",
      author: "Rachel Torres, Founder @ Nexus Media Agency"
    },
    {
      id: "smb",
      title: "Growing Small Businesses",
      badge: "All-in-One",
      icon: Layers,
      headline: "Replace 6 disconnected subscriptions with one affordable, powerful CRM",
      desc: "Eliminate expensive per-seat software taxes. Get world-class contact management, automated booking calendars, email marketing, and phone calling without runaway monthly software bills.",
      benefits: [
        "Consolidate CRM, dialer, SMS tool, and email platform",
        "Simple visual drag-and-drop pipeline interface",
        "Automated Google review requests and reputation management",
        "No complex technical setup or developer maintenance needed"
      ],
      quote: "We canceled HubSpot, JustCall, and ActiveCampaign. We now save over $1,200/month on software alone.",
      author: "Marcus Vance, Owner @ Apex Consulting"
    },
    {
      id: "enterprise",
      title: "Enterprise Revenue Operations",
      badge: "Bank-Grade Security",
      icon: Shield,
      headline: "Granular RBAC, 99.99% SLA, and encrypted server-side credential storage",
      desc: "Scale fearlessly with a rock-solid infrastructure powered by Firebase Cloud Functions (2nd Gen) and Twilio. Protect sensitive client data and enforce strict compliance across large organizations.",
      benefits: [
        "Zero client-side credential exposure (Cloud Function proxying)",
        "Granular role-based permissions (Admin, Agency Staff, Subaccount Rep)",
        "99.99% uptime guarantee with global CDN distribution",
        "Comprehensive audit logs and real-time webhook endpoints"
      ],
      quote: "The technical architecture gives our security team total peace of mind while our sales reps move at full speed.",
      author: "Siddharth Mehta, CTO @ Vanguard Financial"
    },
    {
      id: "marketing",
      title: "Growth & Marketing Teams",
      badge: "Multi-Touch",
      icon: Megaphone,
      headline: "Unite ad campaigns with multi-channel automated nurture sequences",
      desc: "Track every lead source from the first ad click to the final contract signature. Send high-deliverability SendGrid broadcast emails and trigger personalized WhatsApp drips based on behavior.",
      benefits: [
        "SendGrid V3 integration for high-inbox deliverability",
        "Automated multi-step drip campaigns with behavior branching",
        "Tag-based smart segmentation for precision targeting",
        "Real-time ROI attribution across ad channels and phone calls"
      ],
      quote: "Our email deliverability and WhatsApp open rates have never been higher. Marketing and sales are finally synced.",
      author: "Elena Rostova, Head of Growth @ CloudScale"
    }
  ];

  return (
    <section id="solutions" className="py-20 lg:py-32 bg-slate-950 text-white relative">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        {/* Header */}
        <div className="text-center max-w-3xl mx-auto space-y-4 mb-16">
          <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-blue-500/10 border border-blue-500/30 text-blue-300 text-xs font-semibold">
            <Users className="w-3.5 h-3.5 text-blue-400" />
            <span>Tailored Solutions</span>
          </div>

          <h2 className="text-3xl sm:text-5xl font-extrabold tracking-tight text-slate-100">
            Built for Every Revenue Strategy
          </h2>

          <p className="text-base sm:text-lg text-slate-400 font-normal">
            Whether you are an ambitious sales team, a fast-scaling marketing agency, or an enterprise revenue engine, Nirantar adapts to your exact workflow.
          </p>
        </div>

        {/* Horizontal Role Selector */}
        <div className="flex items-center gap-2 overflow-x-auto pb-4 mb-8 custom-scrollbar justify-start lg:justify-center">
          {solutions.map((sol, idx) => (
            <button
              key={sol.id}
              onClick={() => setSelectedSolution(idx)}
              className={cn(
                "flex items-center gap-2.5 px-4 py-2.5 rounded-xl text-xs font-bold whitespace-nowrap transition-all duration-200 cursor-pointer border",
                selectedSolution === idx
                  ? "bg-blue-600 text-white border-blue-500 shadow-lg shadow-blue-600/20"
                  : "bg-slate-900/60 text-slate-400 border-slate-800 hover:text-slate-200 hover:bg-slate-900"
              )}
            >
              <sol.icon className="w-4 h-4" />
              <span>{sol.title}</span>
            </button>
          ))}
        </div>

        {/* Active Solution Card */}
        {(() => {
          const current = solutions[selectedSolution];
          return (
            <div className="rounded-3xl border border-slate-800 bg-slate-900/80 p-6 sm:p-10 shadow-2xl grid grid-cols-1 lg:grid-cols-12 gap-8 items-center animate-in fade-in-0 duration-300">
              <div className="lg:col-span-7 space-y-5">
                <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md bg-blue-500/15 text-blue-300 border border-blue-500/30 text-[11px] font-bold uppercase tracking-wider">
                  {current.badge}
                </span>

                <h3 className="text-2xl sm:text-3xl font-extrabold text-white leading-snug">
                  {current.headline}
                </h3>

                <p className="text-sm text-slate-300 leading-relaxed">
                  {current.desc}
                </p>

                <div className="space-y-2.5 pt-2">
                  {current.benefits.map((b, i) => (
                    <div key={i} className="flex items-start gap-2.5 text-xs text-slate-300">
                      <CheckCircle2 className="w-4 h-4 text-emerald-400 flex-shrink-0 mt-0.5" />
                      <span>{b}</span>
                    </div>
                  ))}
                </div>

                <div className="pt-3">
                  <a
                    href="#pricing"
                    className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold shadow-md shadow-blue-600/30 transition-all"
                  >
                    <span>Start Free Trial for {current.title}</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </a>
                </div>
              </div>

              {/* Right Side Social Quote Box */}
              <div className="lg:col-span-5 rounded-2xl border border-slate-800 bg-slate-950 p-6 space-y-4 shadow-xl">
                <div className="flex items-center gap-1 text-amber-400">
                  {"★".repeat(5)}
                </div>
                <blockquote className="text-sm font-medium text-slate-200 italic leading-relaxed">
                  "{current.quote}"
                </blockquote>
                <div className="pt-2 border-t border-slate-800 flex items-center gap-3">
                  <div className="w-8 h-8 rounded-full bg-gradient-to-tr from-blue-600 to-indigo-600 flex items-center justify-center font-bold text-white text-xs">
                    {current.author[0]}
                  </div>
                  <div>
                    <p className="text-xs font-bold text-white">{current.author.split(",")[0]}</p>
                    <p className="text-[10px] text-slate-400">{current.author.split(",")[1]}</p>
                  </div>
                </div>
              </div>
            </div>
          );
        })()}
      </div>
    </section>
  );
}
