import React from "react";
import { Star, TrendingUp } from "lucide-react";

export default function TestimonialsSection() {
  const reviews = [
    {
      quote:
        "The native Twilio WebRTC dialer and WhatsApp API changed everything for our 35-person sales pod. We cut response times to under a minute and closed an extra $240k in ARR during our first month on Nirantar.",
      author: "Marcus Sterling",
      role: "VP Revenue Operations",
      company: "Apex Scale Corp",
      metric: "+42% Close Rate",
      metricSub: "within 30 days of migration",
      avatarBg: "from-blue-600 to-indigo-600"
    },
    {
      quote:
        "As an agency managing 60+ client brands, nothing compares to Nirantar's sub-account architecture and snapshot cloner. We can launch a fully configured CRM, dialer, and automation funnel for a new client in under 5 minutes.",
      author: "Elena Rostova",
      role: "Managing Director",
      company: "OmniGrowth Digital Agency",
      metric: "5-Min Client Setup",
      metricSub: "replacing 4 manual setup days",
      avatarBg: "from-purple-600 to-pink-600"
    },
    {
      quote:
        "We canceled 5 different software bills (HubSpot, Dialpad, Zapier, Twilio UI wrappers, and Resend). Nirantar replaced all of them with higher reliability and saved our team $18,000 this year alone.",
      author: "Devon Vance",
      role: "Founder & CEO",
      company: "Vanguard Tech Ventures",
      metric: "$18,000/yr Saved",
      metricSub: "in consolidated SaaS fees",
      avatarBg: "from-emerald-600 to-teal-600"
    }
  ];

  return (
    <section className="py-20 lg:py-32 bg-slate-950 text-white relative">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        {/* Header */}
        <div className="text-center max-w-3xl mx-auto space-y-4 mb-16">
          <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-amber-500/10 border border-amber-500/30 text-amber-400 text-xs font-semibold">
            <Star className="w-3.5 h-3.5 fill-amber-400 text-amber-400" />
            <span>Proven Customer Impact</span>
          </div>

          <h2 className="text-3xl sm:text-5xl font-extrabold tracking-tight text-slate-100">
            Trusted by Leaders Who Value Velocity
          </h2>

          <p className="text-base sm:text-lg text-slate-400 font-normal">
            Real outcomes from high-growth sales organizations, agency operators, and revenue leaders using Nirantar CRM daily.
          </p>
        </div>

        {/* Testimonial Cards */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          {reviews.map((r, idx) => (
            <div
              key={idx}
              className="p-6 sm:p-8 rounded-3xl bg-slate-900/80 border border-slate-800/80 flex flex-col justify-between shadow-2xl hover:border-slate-700 transition-all space-y-6"
            >
              <div className="space-y-4">
                {/* Metric Badge */}
                <div className="p-3 rounded-2xl bg-slate-950/80 border border-slate-800 flex items-center justify-between">
                  <div>
                    <p className="text-lg font-bold text-transparent bg-clip-text bg-gradient-to-r from-blue-400 to-emerald-400 font-mono">
                      {r.metric}
                    </p>
                    <p className="text-[10px] text-slate-400 font-medium">{r.metricSub}</p>
                  </div>
                  <TrendingUp className="w-4 h-4 text-emerald-400" />
                </div>

                <div className="flex gap-1 text-amber-400">
                  {"★".repeat(5)}
                </div>

                <p className="text-xs sm:text-sm text-slate-300 leading-relaxed italic">
                  "{r.quote}"
                </p>
              </div>

              <div className="pt-4 border-t border-slate-800/80 flex items-center gap-3">
                <div
                  className={`w-9 h-9 rounded-full bg-gradient-to-tr ${r.avatarBg} flex items-center justify-center font-bold text-white text-xs shadow-sm`}
                >
                  {r.author[0]}
                </div>
                <div>
                  <h4 className="text-xs font-bold text-white">{r.author}</h4>
                  <p className="text-[10px] text-slate-400">
                    {r.role}, <span className="text-slate-300">{r.company}</span>
                  </p>
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
