import React from "react";
import { ArrowRight } from "lucide-react";

export default function ResourcesGrid() {
  const articles = [
    {
      badge: "ENGINEERING",
      title: "How we built sub-second WebRTC dialer & call recording on Firebase",
      desc: "An in-depth look at audio streams, TwiML App routing, and automatic activity logging without latency.",
      href: "#developers",
      bgColor: "bg-amber-600"
    },
    {
      badge: "SECURITY",
      title: "Triple-layer tenant security for multi-account CRM workspaces",
      desc: "How Nirantar isolates Firestore rules, encrypts Twilio tokens server-side, and prevents cross-account data leaks.",
      href: "#developers",
      bgColor: "bg-blue-600"
    },
    {
      badge: "GROWTH PLAYBOOK",
      title: "Scaling your agency to 50+ clients using Account Snapshots",
      desc: "Proven workflows top marketing agencies use to onboard new retainers in 5 minutes with zero manual setup.",
      href: "#developers",
      bgColor: "bg-slate-900"
    }
  ];

  return (
    <section className="py-16 lg:py-24 bg-slate-50 border-t border-slate-200 text-slate-900 text-center">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 space-y-6">
        <div className="space-y-2">
          <span className="text-xs font-mono font-bold uppercase tracking-widest text-slate-500">
            NEWS & GUIDES
          </span>
          <h2 className="text-2xl sm:text-4xl font-extrabold text-slate-900 tracking-tight">
            Keep up to date on everything Nirantar
          </h2>
        </div>

        <div>
          <a
            href="#developers"
            className="inline-flex items-center gap-1.5 px-6 py-2 rounded-full border border-slate-300 bg-white hover:bg-slate-50 text-xs font-bold text-slate-800 shadow-xs transition-colors"
          >
            <span>View all news & guides</span>
          </a>
        </div>

        {/* 3 Editorial Cards (Firebase exact style) */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6 pt-6 text-left">
          {articles.map((art, idx) => (
            <div
              key={idx}
              className="rounded-2xl bg-white border border-slate-200 shadow-xs hover:shadow-lg transition-all duration-200 overflow-hidden flex flex-col justify-between group"
            >
              <div>
                {/* Banner Thumbnail */}
                <div className={`h-40 ${art.bgColor} p-5 flex flex-col justify-between text-white relative overflow-hidden`}>
                  <div className="absolute right-0 bottom-0 opacity-20 -mr-4 -mb-4">
                    <svg className="w-32 h-32" viewBox="0 0 24 24" fill="currentColor">
                      <path d="M12 2C9.5 6 6 9.5 6 14C6 17.31 8.69 20 12 20C15.31 20 18 17.31 18 14C18 9.5 14.5 6 12 2ZM12 18C10.34 18 9 16.66 9 15C9 13 11 11.5 12 9.5C13 11.5 15 13 15 15C15 16.66 13.66 18 12 18Z" />
                    </svg>
                  </div>
                  <span className="text-[10px] font-mono font-bold uppercase tracking-widest bg-black/30 px-2 py-0.5 rounded w-fit backdrop-blur-xs">
                    {art.badge}
                  </span>
                  <span className="text-sm font-bold leading-snug drop-shadow-xs line-clamp-2">
                    {art.title}
                  </span>
                </div>

                {/* Content */}
                <div className="p-5 space-y-2">
                  <h3 className="text-sm font-bold text-slate-900 group-hover:text-amber-600 transition-colors">
                    {art.title}
                  </h3>
                  <p className="text-xs text-slate-600 leading-relaxed">
                    {art.desc}
                  </p>
                </div>
              </div>

              <div className="p-5 pt-0">
                <a
                  href={art.href}
                  className="inline-flex items-center text-xs font-bold text-amber-700 hover:text-amber-800 transition-colors"
                >
                  <span>Read guide</span>
                  <ArrowRight className="w-3.5 h-3.5 ml-1 group-hover:translate-x-1 transition-transform" />
                </a>
              </div>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
