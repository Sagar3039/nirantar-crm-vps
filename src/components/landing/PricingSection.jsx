import React, { useState } from "react";
import { Link } from "react-router-dom";
import { Check, ArrowRight, ShieldCheck, Zap } from "lucide-react";
import { cn } from "@/lib/utils";
import { LANDING_PRICES } from "@/lib/landingPlanPrices";

export default function PricingSection() {
  const [billingCycle, setBillingCycle] = useState("annual"); // 'monthly' | 'annual'

  // Prices come from LANDING_PRICES, which a test keeps in step with PLANS in functions/src/billing/core.js.
  const plans = [
    {
      name: "Starter",
      badge: "Solo & Small Teams",
      priceMonthly: LANDING_PRICES.starter.monthly,
      priceAnnual: LANDING_PRICES.starter.annual,
      desc: "Everything you need to run your own business: CRM, dialer, 2-way SMS and automation.",
      features: [
        "Up to 3 Sub-Account Workspaces",
        "Unlimited Users & Contacts",
        "In-Browser WebRTC Power Dialer & Call Recording",
        "2-Way SMS, Email & Visual Pipelines",
        "Workflows, Sites, Reviews & Reporting",
        "Pay-as-you-go wallet for SMS, calls & email",
        "Standard Support"
      ],
      ctaText: "Start 14-Day Starter Trial",
      popular: false
    },
    {
      name: "Unlimited",
      badge: "Most Popular for Agencies",
      priceMonthly: LANDING_PRICES.unlimited.monthly,
      priceAnnual: LANDING_PRICES.unlimited.annual,
      desc: "Unlimited client sub-accounts with white-label, API access and rebilling at cost.",
      features: [
        "Everything in Starter",
        "Unlimited Client Sub-Accounts",
        "Account Snapshots (1-Click System Cloner)",
        "White-Label: Custom Domain, Menu & System Emails",
        "REST API & Private Integrations",
        "Memberships & App Marketplace",
        "Wallet Rebilling at Cost",
        "Optional Add-Ons (Conversation AI, Premium Workflow Actions)"
      ],
      ctaText: "Start 14-Day Agency Trial",
      popular: true
    },
    {
      name: "Agency Pro",
      badge: "SaaS Mode for Resellers",
      priceMonthly: LANDING_PRICES.agency_pro.monthly,
      priceAnnual: LANDING_PRICES.agency_pro.annual,
      desc: "Resell the platform as your own branded software and earn markup on every message and call.",
      features: [
        "Everything in Unlimited",
        "SaaS Configurator: Sell Your Own Plans to Clients",
        "Stripe Connect & Client Sign-Up Billing",
        "Rebilling With Your Own Markup",
        "AI Agents Included",
        "White-Label Mobile App (Add-On)",
        "Priority Support & Onboarding"
      ],
      ctaText: "Start 14-Day Pro Trial",
      popular: false
    }
  ];

  return (
    <section id="pricing" className="py-20 lg:py-32 bg-slate-950 text-white relative">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        {/* Header */}
        <div className="text-center max-w-3xl mx-auto space-y-4 mb-12">
          <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-blue-500/10 border border-blue-500/30 text-blue-300 text-xs font-semibold">
            <Zap className="w-3.5 h-3.5 text-blue-400" />
            <span>Simple, Predictable Pricing</span>
          </div>

          <h2 className="text-3xl sm:text-5xl font-extrabold tracking-tight text-slate-100">
            Transparent Plans for Every Growth Stage
          </h2>

          <p className="text-base sm:text-lg text-slate-400 font-normal">
            No hidden seat penalties. No opaque usage markups. Scale your revenue with full peace of mind.
          </p>

          {/* Billing Toggle */}
          <div className="pt-4 flex items-center justify-center gap-3">
            <span
              className={cn(
                "text-xs font-semibold cursor-pointer transition-colors",
                billingCycle === "monthly" ? "text-white" : "text-slate-500"
              )}
              onClick={() => setBillingCycle("monthly")}
            >
              Monthly Billing
            </span>

            <button
              type="button"
              onClick={() => setBillingCycle(billingCycle === "monthly" ? "annual" : "monthly")}
              className="w-12 h-6 rounded-full bg-slate-800 border border-slate-700 p-0.5 flex items-center transition-colors cursor-pointer"
            >
              <div
                className={cn(
                  "w-5 h-5 rounded-full bg-blue-500 transition-transform duration-200",
                  billingCycle === "annual" ? "translate-x-6" : "translate-x-0"
                )}
              />
            </button>

            <span
              className={cn(
                "text-xs font-semibold cursor-pointer flex items-center gap-1.5 transition-colors",
                billingCycle === "annual" ? "text-white" : "text-slate-500"
              )}
              onClick={() => setBillingCycle("annual")}
            >
              <span>Annual Billing</span>
              <span className="text-[10px] font-bold bg-emerald-500/20 text-emerald-400 border border-emerald-500/40 px-2 py-0.5 rounded-full">
                Save 20%
              </span>
            </span>
          </div>
        </div>

        {/* Pricing Cards Grid */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-stretch">
          {plans.map((plan, idx) => {
            const price = billingCycle === "annual" ? plan.priceAnnual : plan.priceMonthly;
            return (
              <div
                key={idx}
                className={cn(
                  "rounded-3xl p-6 sm:p-8 flex flex-col justify-between transition-all duration-300 relative",
                  plan.popular
                    ? "bg-slate-900 border-2 border-blue-500 shadow-2xl shadow-blue-500/20 lg:-translate-y-2"
                    : "bg-slate-900/60 border border-slate-800 hover:border-slate-700"
                )}
              >
                {plan.popular && (
                  <div className="absolute -top-3.5 left-1/2 -translate-x-1/2 px-3 py-1 bg-blue-600 rounded-full text-[11px] font-bold text-white uppercase tracking-wider shadow-md">
                    Most Popular
                  </div>
                )}

                <div className="space-y-6">
                  <div>
                    <span className="text-xs font-mono font-bold text-blue-400 uppercase tracking-wider">
                      {plan.badge}
                    </span>
                    <h3 className="text-2xl font-bold text-white mt-1">{plan.name}</h3>
                    <p className="text-xs text-slate-400 mt-2 leading-relaxed">{plan.desc}</p>
                  </div>

                  {/* Price */}
                  <div className="flex items-baseline gap-1">
                    <span className="text-4xl sm:text-5xl font-extrabold text-white font-mono">
                      ${price}
                    </span>
                    <span className="text-xs text-slate-400 font-medium">/ month</span>
                  </div>

                  {/* Features list */}
                  <div className="space-y-3 pt-2 border-t border-slate-800">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                      What's Included:
                    </span>
                    {plan.features.map((f, i) => (
                      <div key={i} className="flex items-start gap-2.5 text-xs text-slate-300">
                        <Check className="w-4 h-4 text-emerald-400 flex-shrink-0 mt-0.5" />
                        <span>{f}</span>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="pt-8">
                  <Link
                    to="/login?mode=signup"
                    className={cn(
                      "w-full py-3 rounded-xl font-bold text-xs flex items-center justify-center gap-2 transition-all shadow-md",
                      plan.popular
                        ? "bg-blue-600 hover:bg-blue-500 text-white shadow-blue-600/30"
                        : "bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700"
                    )}
                  >
                    <span>{plan.ctaText}</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </Link>
                </div>
              </div>
            );
          })}
        </div>

        {/* Satisfaction Guarantee Notice */}
        <div className="mt-12 p-4 rounded-2xl bg-slate-900/60 border border-slate-800 text-center max-w-2xl mx-auto flex items-center justify-center gap-2 text-xs text-slate-400">
          <ShieldCheck className="w-4 h-4 text-emerald-400 flex-shrink-0" />
          <span>All plans include a 14-day free trial. $0 today, cancel anytime before it ends.</span>
        </div>
      </div>
    </section>
  );
}
