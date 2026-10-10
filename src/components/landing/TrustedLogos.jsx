import React from "react";

export default function TrustedLogos() {
  const brands = [
    { name: "The New York Times", font: "font-serif tracking-tight" },
    { name: "Vanguard Media", font: "font-sans font-black tracking-wider" },
    { name: "Halfbrick Studios", font: "font-mono font-bold tracking-tight" },
    { name: "Duolingo For Teams", font: "font-sans font-extrabold tracking-tight" },
    { name: "Lyft Business", font: "font-sans font-black italic tracking-tighter" },
    { name: "Venmo Growth", font: "font-sans font-bold tracking-tight" },
    { name: "The Economist Group", font: "font-serif italic font-bold" },
    { name: "Trivago Enterprise", font: "font-sans font-extrabold tracking-tight" },
  ];

  return (
    <section className="py-16 lg:py-24 bg-white text-slate-900 border-t border-slate-200 text-center">
      <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 space-y-6">
        <div className="space-y-3">
          <h2 className="text-2xl sm:text-3xl font-extrabold text-slate-900 tracking-tight">
            Trusted by the largest revenue teams and agencies
          </h2>
          <p className="text-xs sm:text-sm text-slate-600 max-w-2xl mx-auto leading-relaxed">
            Revenue teams and high-growth agencies around the world use Nirantar to capture leads, orchestrate voice and WhatsApp conversations, and scale their pipeline.
          </p>
        </div>

        {/* Logo Wall */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-6 sm:gap-8 pt-8 items-center justify-center">
          {brands.map((b, idx) => (
            <div
              key={idx}
              className="p-4 rounded-xl flex items-center justify-center text-slate-400 hover:text-slate-900 transition-colors opacity-70 hover:opacity-100"
            >
              <span className={`text-base sm:text-lg ${b.font}`}>
                {b.name}
              </span>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
