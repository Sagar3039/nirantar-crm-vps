import { useMemo } from "react";
import {
  TrendingUp,
  DollarSign,
  Trophy,
  Sparkles,
  Hash,
  Calendar
} from "lucide-react";
import { formatCurrency, formatCompactCurrency } from "./pipelineConstants";

export default function ForecastTab({
  pipeline,
  stages = [],
  deals = [],
  onOpenOpportunity
}) {
  const kpis = useMemo(() => {
    const openDeals = deals.filter((d) => d.status === "open" || !d.status);
    const wonDeals = deals.filter((d) => d.status === "won");
    const lostDeals = deals.filter((d) => d.status === "lost");

    const totalPipelineValue = openDeals.reduce((sum, d) => sum + (Number(d.value) || 0), 0);
    const wonRevenue = wonDeals.reduce((sum, d) => sum + (Number(d.value) || 0), 0);

    const closedCount = wonDeals.length + lostDeals.length;
    const winRate =
      closedCount > 0
        ? Math.round((wonDeals.length / closedCount) * 100)
        : deals.length > 0
        ? Math.round((wonDeals.length / deals.length) * 100)
        : 0;

    const avgDealSize = openDeals.length > 0 ? Math.round(totalPipelineValue / openDeals.length) : 0;

    const weightedForecast = openDeals.reduce((sum, d) => {
      const prob = typeof d.probability === "number" ? d.probability : 50;
      return sum + (Number(d.value) || 0) * (prob / 100);
    }, 0);

    return {
      totalPipelineValue,
      wonRevenue,
      winRate,
      avgDealSize,
      weightedForecast,
      openCount: openDeals.length,
      wonCount: wonDeals.length,
      totalCount: deals.length
    };
  }, [deals]);

  const stageBreakdown = useMemo(() => {
    return stages.map((st) => {
      const stName = typeof st === "string" ? st : st.name;
      const stageDeals = deals.filter(
        (d) => (d.stage || stages[0]?.name) === stName && (d.status === "open" || !d.status)
      );
      const totalSum = stageDeals.reduce((sum, d) => sum + (Number(d.value) || 0), 0);
      const weightedSum = stageDeals.reduce((sum, d) => {
        const prob = typeof d.probability === "number" ? d.probability : 50;
        return sum + (Number(d.value) || 0) * (prob / 100);
      }, 0);

      return {
        name: stName,
        color: st.color || "#3b82f6",
        count: stageDeals.length,
        totalSum,
        weightedSum,
        deals: stageDeals
      };
    });
  }, [stages, deals]);

  // Deals closing soon
  const upcomingDeals = useMemo(() => {
    return deals
      .filter((d) => (d.status === "open" || !d.status) && d.close_date)
      .sort((a, b) => new Date(a.close_date) - new Date(b.close_date))
      .slice(0, 8);
  }, [deals]);

  return (
    <div className="space-y-6 animate-in fade-in duration-200">
      {/* 1. Metric Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3.5">
        <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-2xs space-y-1">
          <div className="flex items-center justify-between text-slate-500">
            <span className="text-[10px] font-bold uppercase tracking-wider">Pipeline Value</span>
            <DollarSign className="w-4 h-4 text-[#155eef]" />
          </div>
          <p className="text-xl font-bold text-slate-900 tracking-tight">
            {formatCurrency(kpis.totalPipelineValue)}
          </p>
          <p className="text-[11px] text-slate-400">{kpis.openCount} open opportunities</p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-2xs space-y-1">
          <div className="flex items-center justify-between text-slate-500">
            <span className="text-[10px] font-bold uppercase tracking-wider">Weighted Forecast</span>
            <Sparkles className="w-4 h-4 text-amber-500" />
          </div>
          <p className="text-xl font-bold text-slate-900 tracking-tight">
            {formatCurrency(kpis.weightedForecast)}
          </p>
          <p className="text-[11px] text-slate-400">Probability adjusted</p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-2xs space-y-1">
          <div className="flex items-center justify-between text-slate-500">
            <span className="text-[10px] font-bold uppercase tracking-wider">Won Revenue</span>
            <Trophy className="w-4 h-4 text-emerald-600" />
          </div>
          <p className="text-xl font-bold text-emerald-600 tracking-tight">
            {formatCurrency(kpis.wonRevenue)}
          </p>
          <p className="text-[11px] text-slate-400">{kpis.wonCount} won opportunities</p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-2xs space-y-1">
          <div className="flex items-center justify-between text-slate-500">
            <span className="text-[10px] font-bold uppercase tracking-wider">Win Rate</span>
            <TrendingUp className="w-4 h-4 text-blue-500" />
          </div>
          <p className="text-xl font-bold text-slate-900 tracking-tight">{kpis.winRate}%</p>
          <p className="text-[11px] text-slate-400">Won vs total closed</p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-2xs space-y-1 col-span-2 sm:col-span-1">
          <div className="flex items-center justify-between text-slate-500">
            <span className="text-[10px] font-bold uppercase tracking-wider">Average Deal Size</span>
            <Hash className="w-4 h-4 text-indigo-500" />
          </div>
          <p className="text-xl font-bold text-slate-900 tracking-tight">
            {formatCompactCurrency(kpis.avgDealSize)}
          </p>
          <p className="text-[11px] text-slate-400">Per open opportunity</p>
        </div>
      </div>

      {/* 2. Main Funnel & Stage Progression Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Stage Funnel Velocity */}
        <div className="lg:col-span-2 bg-white border border-slate-200 rounded-xl p-5 shadow-2xs space-y-5">
          <div className="flex items-center justify-between border-b border-slate-100 pb-3">
            <div>
              <h3 className="text-sm font-bold text-slate-900">Pipeline Stage Funnel & Velocity</h3>
              <p className="text-xs text-slate-500">
                Revenue volume and opportunity distribution across active stages
              </p>
            </div>
            <span className="text-xs font-semibold px-2.5 py-1 rounded-full bg-slate-100 text-slate-600">
              {pipeline?.name || "Pipeline"}
            </span>
          </div>

          <div className="space-y-4">
            {stageBreakdown.map((sb, idx) => {
              const pct =
                kpis.totalPipelineValue > 0
                  ? Math.round((sb.totalSum / kpis.totalPipelineValue) * 100)
                  : 0;

              return (
                <div key={sb.name} className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <div className="flex items-center gap-2">
                      <span
                        className="w-2.5 h-2.5 rounded-full flex-shrink-0"
                        style={{ backgroundColor: sb.color }}
                      />
                      <span className="font-semibold text-slate-800">{sb.name}</span>
                      <span className="text-slate-400 font-mono text-[11px]">
                        ({sb.count} deals • {pct}% of pipeline)
                      </span>
                    </div>

                    <div className="text-right">
                      <span className="font-bold text-slate-900">{formatCurrency(sb.totalSum)}</span>
                      {sb.weightedSum > 0 && (
                        <span className="text-[10px] text-slate-400 block">
                          Forecast: {formatCompactCurrency(sb.weightedSum)}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="w-full h-2.5 bg-slate-100 rounded-full overflow-hidden">
                    <div
                      className="h-full rounded-full transition-all duration-300"
                      style={{
                        width: `${Math.max(pct, sb.count > 0 ? 4 : 0)}%`,
                        backgroundColor: sb.color
                      }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Target Closing Deals */}
        <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-2xs space-y-4">
          <div className="border-b border-slate-100 pb-3">
            <h4 className="text-sm font-bold text-slate-900">Target Closes Schedule</h4>
            <p className="text-xs text-slate-500">Deals closing next on calendar</p>
          </div>

          {upcomingDeals.length === 0 ? (
            <div className="py-12 text-center text-xs text-slate-400 space-y-2">
              <Calendar className="w-8 h-8 mx-auto text-slate-300" />
              <p>No opportunities with upcoming close dates scheduled</p>
            </div>
          ) : (
            <div className="space-y-2.5 divide-y divide-slate-100">
              {upcomingDeals.map((deal) => (
                <div
                  key={deal.id}
                  onClick={() => onOpenOpportunity?.(deal)}
                  className="pt-2.5 first:pt-0 flex items-center justify-between cursor-pointer hover:bg-slate-50/80 p-1.5 rounded-lg transition-colors group"
                >
                  <div className="min-w-0 pr-2">
                    <p className="text-xs font-bold text-slate-800 truncate group-hover:text-[#155eef]">
                      {deal.title}
                    </p>
                    <p className="text-[10px] text-slate-400 truncate">
                      {deal.contact_name || "Unassigned"} • {deal.stage}
                    </p>
                  </div>
                  <div className="text-right flex-shrink-0">
                    <p className="text-xs font-mono font-bold text-slate-900">
                      {formatCurrency(deal.value)}
                    </p>
                    <p className="text-[10px] text-slate-400">
                      {new Date(deal.close_date).toLocaleDateString([], {
                        month: "short",
                        day: "numeric"
                      })}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
