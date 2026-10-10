import React, { useState } from "react";
import { Calculator, ArrowRight } from "lucide-react";

export default function RoiCalculator() {
  const [reps, setReps] = useState(8);
  const [leads, setLeads] = useState(400);
  const [dealValue, setDealValue] = useState(2500);

  // Calculations
  const hoursSavedPerWeek = reps * 6.5;
  const currentConversionRate = 0.05;
  const improvedConversionRate = 0.075; // +50% relative lift via 30s response time
  const additionalDealsPerYear = Math.round(leads * (improvedConversionRate - currentConversionRate) * 12);
  const annualRevenueLift = additionalDealsPerYear * dealValue;
  const softwareSavingsPerYear = reps * 180 * 12; // Replacing $180/mo per rep in fragmented subscriptions

  return (
    <section className="py-20 lg:py-32 bg-slate-950 text-white relative">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        {/* Header */}
        <div className="text-center max-w-3xl mx-auto space-y-4 mb-16">
          <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-500/10 border border-emerald-500/30 text-emerald-400 text-xs font-semibold">
            <Calculator className="w-3.5 h-3.5" />
            <span>Interactive ROI Estimator</span>
          </div>

          <h2 className="text-3xl sm:text-5xl font-extrabold tracking-tight text-slate-100">
            Calculate Your Revenue Acceleration
          </h2>

          <p className="text-base sm:text-lg text-slate-400 font-normal">
            See how much more revenue your team can unlock by cutting speed-to-lead to seconds and automating pipeline follow-ups.
          </p>
        </div>

        {/* Calculator Grid */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-center bg-slate-900/80 border border-slate-800 rounded-3xl p-6 sm:p-10 shadow-2xl">
          {/* Sliders Input Area */}
          <div className="lg:col-span-6 space-y-6">
            {/* Slider 1: Reps */}
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs font-bold text-slate-200">
                <span>Active Sales Reps / Agents</span>
                <span className="text-blue-400 font-mono text-sm">{reps} Reps</span>
              </div>
              <input
                type="range"
                min="1"
                max="50"
                value={reps}
                onChange={(e) => setReps(Number(e.target.value))}
                className="w-full accent-blue-500 cursor-pointer h-2 bg-slate-800 rounded-lg appearance-none"
              />
              <div className="flex justify-between text-[10px] text-slate-500 font-mono">
                <span>1 Rep</span>
                <span>25 Reps</span>
                <span>50 Reps</span>
              </div>
            </div>

            {/* Slider 2: Inbound Leads */}
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs font-bold text-slate-200">
                <span>Monthly Inbound Leads</span>
                <span className="text-purple-400 font-mono text-sm">{leads.toLocaleString()} Leads/mo</span>
              </div>
              <input
                type="range"
                min="50"
                max="3000"
                step="50"
                value={leads}
                onChange={(e) => setLeads(Number(e.target.value))}
                className="w-full accent-purple-500 cursor-pointer h-2 bg-slate-800 rounded-lg appearance-none"
              />
              <div className="flex justify-between text-[10px] text-slate-500 font-mono">
                <span>50</span>
                <span>1,500</span>
                <span>3,000+</span>
              </div>
            </div>

            {/* Slider 3: Deal Value */}
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs font-bold text-slate-200">
                <span>Average Deal Value</span>
                <span className="text-emerald-400 font-mono text-sm">${dealValue.toLocaleString()}</span>
              </div>
              <input
                type="range"
                min="200"
                max="15000"
                step="100"
                value={dealValue}
                onChange={(e) => setDealValue(Number(e.target.value))}
                className="w-full accent-emerald-500 cursor-pointer h-2 bg-slate-800 rounded-lg appearance-none"
              />
              <div className="flex justify-between text-[10px] text-slate-500 font-mono">
                <span>$200</span>
                <span>$7,500</span>
                <span>$15,000</span>
              </div>
            </div>

            <div className="p-3.5 rounded-xl bg-slate-950/70 border border-slate-800 text-xs text-slate-400 space-y-1">
              <span className="font-bold text-slate-200">The Speed-to-Lead Multiplier:</span>
              <p>
                Responding to an inbound prospect within 60 seconds increases conversion probability by up to 391% compared to a 1-hour delay.
              </p>
            </div>
          </div>

          {/* Realtime Outputs Display Card */}
          <div className="lg:col-span-6 rounded-2xl bg-gradient-to-tr from-blue-950/60 via-slate-950 to-indigo-950/60 border border-blue-500/30 p-6 sm:p-8 space-y-6 shadow-xl">
            <div className="space-y-1">
              <span className="text-[11px] font-bold uppercase tracking-wider text-blue-400">
                Projected Annual Impact
              </span>
              <h3 className="text-3xl sm:text-4xl font-extrabold text-transparent bg-clip-text bg-gradient-to-r from-emerald-400 via-teal-300 to-cyan-300 font-mono">
                +${annualRevenueLift.toLocaleString()}
              </h3>
              <p className="text-xs text-slate-300">
                Additional annual revenue gained from faster lead engagement & automated follow-ups
              </p>
            </div>

            {/* Quick Metrics Breakdown */}
            <div className="grid grid-cols-2 gap-3 pt-2">
              <div className="p-3 rounded-xl bg-slate-900/90 border border-slate-800 space-y-1">
                <span className="text-[10px] text-slate-400 font-semibold uppercase">Additional Deals Won</span>
                <p className="text-xl font-bold text-white font-mono">+{additionalDealsPerYear} Deals/yr</p>
              </div>

              <div className="p-3 rounded-xl bg-slate-900/90 border border-slate-800 space-y-1">
                <span className="text-[10px] text-slate-400 font-semibold uppercase">Team Time Saved</span>
                <p className="text-xl font-bold text-white font-mono">{hoursSavedPerWeek} hrs/wk</p>
              </div>

              <div className="p-3 rounded-xl bg-slate-900/90 border border-slate-800 space-y-1">
                <span className="text-[10px] text-slate-400 font-semibold uppercase">SaaS Software Saved</span>
                <p className="text-xl font-bold text-emerald-400 font-mono">${softwareSavingsPerYear.toLocaleString()}/yr</p>
              </div>

              <div className="p-3 rounded-xl bg-slate-900/90 border border-slate-800 space-y-1">
                <span className="text-[10px] text-slate-400 font-semibold uppercase">Est. Nirantar ROI</span>
                <p className="text-xl font-bold text-blue-400 font-mono">14.2x</p>
              </div>
            </div>

            <div className="pt-2">
              <a
                href="#pricing"
                className="w-full py-3 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-500 hover:to-indigo-500 text-white text-xs font-bold flex items-center justify-center gap-2 shadow-lg shadow-blue-600/30 transition-all cursor-pointer"
              >
                <span>Unlock This Revenue with Nirantar</span>
                <ArrowRight className="w-4 h-4" />
              </a>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
