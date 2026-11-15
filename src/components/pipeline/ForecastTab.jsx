import { useMemo } from "react";
import {
  TrendingUp,
  DollarSign,
  Trophy,
  Sparkles,
  Hash,
  Calendar
} from "lucide-react";
import { formatCurrency, formatCompactCurrency, dealStageName } from "./pipelineConstants";
import { StatCard, Section, EmptyState, StatusPill } from "@/components/app/kit";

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
        (d) => (dealStageName(d, stages) || stages[0]?.name) === stName && (d.status === "open" || !d.status)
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
    <div className="flex flex-col gap-6">
      {/* 1. KPIs */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        <StatCard label="Pipeline Value" icon={DollarSign} value={formatCurrency(kpis.totalPipelineValue)} hint={`${kpis.openCount} open opportunities`} />
        <StatCard label="Weighted Forecast" icon={Sparkles} value={formatCurrency(kpis.weightedForecast)} hint="Adjusted by probability" />
        <StatCard label="Won Revenue" icon={Trophy} value={formatCurrency(kpis.wonRevenue)} hint={`${kpis.wonCount} won opportunities`} />
        <StatCard label="Win Rate" icon={TrendingUp} value={`${kpis.winRate}%`} hint="Won out of all closed" />
        <StatCard label="Average Deal Size" icon={Hash} value={formatCompactCurrency(kpis.avgDealSize)} hint="Per open opportunity" className="col-span-2 sm:col-span-1" />
      </div>

      {/* 2. Stage breakdown + upcoming closes */}
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
        <Section
          className="lg:col-span-2"
          title="Value by Stage"
          description="How open value is spread across the stages of this pipeline."
          actions={<StatusPill tone="neutral" dot={false}>{pipeline?.name || "Pipeline"}</StatusPill>}
        >
          <ul className="flex flex-col gap-4">
            {stageBreakdown.map((sb) => {
              const pct =
                kpis.totalPipelineValue > 0
                  ? Math.round((sb.totalSum / kpis.totalPipelineValue) * 100)
                  : 0;

              return (
                <li key={sb.name} className="flex flex-col gap-1.5">
                  <div className="flex items-baseline justify-between gap-3 text-[13px]">
                    <div className="flex min-w-0 items-baseline gap-2">
                      <span className="truncate font-medium text-ink">{sb.name}</span>
                      <span className="shrink-0 text-[12px] text-ink-4 tabular-nums">
                        {sb.count} {sb.count === 1 ? "deal" : "deals"} · {pct}%
                      </span>
                    </div>
                    <div className="shrink-0 text-right tabular-nums">
                      <span className="font-medium text-ink">{formatCurrency(sb.totalSum)}</span>
                      {sb.weightedSum > 0 && (
                        <span className="ml-2 text-[12px] text-ink-3">
                          {formatCompactCurrency(sb.weightedSum)} weighted
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-3">
                    <div
                      className="h-full rounded-full bg-primary transition-[width] duration-300"
                      style={{ width: `${Math.max(pct, sb.count > 0 ? 4 : 0)}%` }}
                    />
                  </div>
                </li>
              );
            })}
          </ul>
        </Section>

        <Section title="Closing Next" description="Open deals ordered by expected close date." flush>
          {upcomingDeals.length === 0 ? (
            <EmptyState
              compact
              icon={Calendar}
              title="No Close Dates Set"
              body="Add an expected close date to an open opportunity to see it here."
            />
          ) : (
            <ul className="divide-y divide-line border-t border-line">
              {upcomingDeals.map((deal) => (
                <li key={deal.id}>
                  <button
                    type="button"
                    onClick={() => onOpenOpportunity?.(deal)}
                    className="flex w-full items-center justify-between gap-3 px-5 py-2.5 text-left transition-colors hover:bg-surface-2"
                  >
                    <span className="min-w-0">
                      <span className="block truncate text-[13px] font-medium text-ink">{deal.title}</span>
                      <span className="block truncate text-[12px] text-ink-3">
                        {deal.contact_name || "Unassigned"} · {deal.stage}
                      </span>
                    </span>
                    <span className="shrink-0 text-right tabular-nums">
                      <span className="block text-[13px] font-medium text-ink">{formatCurrency(deal.value)}</span>
                      <span className="block text-[12px] text-ink-3">
                        {new Date(deal.close_date).toLocaleDateString([], { month: "short", day: "numeric" })}
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Section>
      </div>
    </div>
  );
}

