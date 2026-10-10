import React, { useState } from "react";
import { HelpCircle, ChevronDown, ChevronUp } from "lucide-react";
import { cn } from "@/lib/utils";

export default function FaqSection() {
  const [openIndex, setOpenIndex] = useState(0);

  const faqs = [
    {
      q: "How does Nirantar integrate with Twilio and SendGrid?",
      a: "Nirantar connects directly to your Twilio and SendGrid accounts via server-side Cloud Functions. You enter your API credentials once in your settings (or per sub-account), and Nirantar handles the WebRTC browser dialer, TwiML App routing, incoming call webhooks, SMS delivery callbacks, WhatsApp sandboxes, and SendGrid broadcast emails seamlessly."
    },
    {
      q: "How do multi-tenant sub-accounts work for marketing agencies?",
      a: "Agencies get a master Agency Dashboard with complete oversight of all client workspaces. Each sub-account is fully isolated with its own contacts, pipelines, phone numbers, and staff permissions. You can also use Account Snapshots to clone pipelines and automations into new client accounts with a single click."
    },
    {
      q: "Can I bring and port my existing phone numbers?",
      a: "Yes! Any phone number you own in Twilio (toll-free, local US/UK/international, or mobile) can be assigned to your sub-accounts in Nirantar. You can also provision new numbers directly from your Twilio Console."
    },
    {
      q: "How is my sensitive data protected?",
      a: "Nirantar is architected on Google Cloud / Firebase enterprise infrastructure. All customer records are guarded by strict Firestore security rules that deny direct unauthorized access. Twilio Auth Tokens and SendGrid keys are never exposed in browser network payloads."
    },
    {
      q: "Do you charge extra per-seat or per-user fees?",
      a: "No! Nirantar is designed around simple, transparent flat-rate tiers. You can add your sales reps, account managers, and agency team members without paying punitive per-seat software taxes."
    },
    {
      q: "How does the 14-day free trial work?",
      a: "You get full, unrestricted access to the entire Nirantar platform for 14 days. No credit card is required to sign up. If you decide Nirantar is right for your team, you can activate your subscription anytime."
    }
  ];

  return (
    <section id="faq" className="py-20 lg:py-28 bg-[#FAFAFB] border-y border-slate-200/80 text-slate-900 relative">
      <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8">
        {/* Header */}
        <div className="text-center space-y-3.5 mb-12">
          <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-blue-50 border border-blue-200 text-blue-700 text-xs font-bold">
            <HelpCircle className="w-3.5 h-3.5" />
            <span>Frequently Asked Questions</span>
          </div>

          <h2 className="text-3xl sm:text-5xl font-black tracking-tight text-slate-950">
            Everything You Need to Know
          </h2>

          <p className="text-sm sm:text-base text-slate-600 font-normal max-w-2xl mx-auto">
            Have questions before making the switch? Here are answers to common questions about migrating to Nirantar.
          </p>
        </div>

        {/* FAQ Accordion List */}
        <div className="space-y-3">
          {faqs.map((faq, idx) => {
            const isOpen = openIndex === idx;
            return (
              <div
                key={idx}
                className={cn(
                  "rounded-2xl border transition-all duration-200 overflow-hidden",
                  isOpen
                    ? "bg-white border-blue-500/60 shadow-md shadow-blue-500/5"
                    : "bg-white/80 border-slate-200 hover:border-slate-300 shadow-2xs"
                )}
              >
                <button
                  type="button"
                  onClick={() => setOpenIndex(isOpen ? null : idx)}
                  className="w-full p-5 text-left flex items-center justify-between gap-4 cursor-pointer focus:outline-none"
                >
                  <span className="text-sm font-bold text-slate-900">
                    {faq.q}
                  </span>
                  {isOpen ? (
                    <ChevronUp className="w-4 h-4 text-blue-600 flex-shrink-0" />
                  ) : (
                    <ChevronDown className="w-4 h-4 text-slate-400 flex-shrink-0" />
                  )}
                </button>

                {isOpen && (
                  <div className="px-5 pb-5 text-xs sm:text-sm text-slate-600 leading-relaxed border-t border-slate-100 pt-3 animate-in fade-in-0 duration-200">
                    {faq.a}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
